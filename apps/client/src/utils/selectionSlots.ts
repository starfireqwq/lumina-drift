import type { SelectionSnapshot } from '@atelier/shared';

/**
 * Selections kept by versions before 1.9.0: up to 8 per canvas in localStorage. Only read now, to move
 * them to the project's saved selections (see savedSelections.ts).
 */

export interface SelectionSlot {
  id: string;
  name: string;
  savedAt: string;
  snapshot: SelectionSnapshot;
}

interface StoredSlot extends Omit<SelectionSlot, 'snapshot'> {
  width: number;
  height: number;
  bounds: SelectionSnapshot['bounds'];
  activePixelCount: number;
  compression: SelectionSnapshot['compression'];
  data: string;
}

export const SELECTION_SLOT_LIMIT = 8;
const keyFor = (canvasId: string) => `atelier_selection_slots:${canvasId}`;

function fromBase64(text: string): Uint8Array {
  const s = atob(text);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

const isStored = (v: unknown): v is StoredSlot => {
  const o = v as StoredSlot;
  return Boolean(o && typeof o.id === 'string' && typeof o.name === 'string' && typeof o.data === 'string' &&
    Number.isFinite(o.width) && Number.isFinite(o.height) && Number.isFinite(o.activePixelCount) && o.bounds &&
    (o.compression === 'lz4' || o.compression === 'raw'));
};

export function loadSelectionSlots(canvasId: string | null | undefined, storage: Storage | null = globalThis.localStorage ?? null): SelectionSlot[] {
  if (!canvasId || !storage) return [];
  try {
    const parsed = JSON.parse(storage.getItem(keyFor(canvasId)) || '[]');
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isStored).slice(0, SELECTION_SLOT_LIMIT).map((s) => ({
      id: s.id,
      name: s.name.slice(0, 40),
      savedAt: s.savedAt,
      snapshot: {
        width: s.width, height: s.height, bounds: { ...s.bounds }, activePixelCount: s.activePixelCount,
        compression: s.compression, data: fromBase64(s.data),
      },
    }));
  } catch {
    return [];
  }
}

export function clearSelectionSlots(canvasId: string, storage: Storage | null = globalThis.localStorage ?? null): void {
  try { storage?.removeItem(keyFor(canvasId)); } catch { /* storage blocked: nothing was kept there */ }
}

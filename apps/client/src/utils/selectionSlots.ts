import type { SelectionSnapshot } from '@atelier/shared';

/**
 * 選區暫存槽: up to 8 named selections kept per canvas on this device (localStorage, the compact
 * LZ4 snapshot as base64), to save a frequently used selection and load it back later.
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
/** Base64 budget for one slot (a few MB of localStorage stays free for everything else) */
export const SELECTION_SLOT_MAX_CHARS = 1_200_000;
const keyFor = (canvasId: string) => `atelier_selection_slots:${canvasId}`;

function toBase64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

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

function persist(canvasId: string, slots: SelectionSlot[], storage: Storage): boolean {
  const stored: StoredSlot[] = slots.map(({ snapshot, ...rest }) => ({
    ...rest,
    width: snapshot.width, height: snapshot.height, bounds: snapshot.bounds, activePixelCount: snapshot.activePixelCount,
    compression: snapshot.compression, data: toBase64(snapshot.data),
  }));
  try {
    storage.setItem(keyFor(canvasId), JSON.stringify(stored));
    return true;
  } catch {
    return false;
  }
}

export type SaveSlotResult = 'saved' | 'too_large' | 'storage_full' | 'empty';

/** Adds a slot at the top (the oldest drops past the limit) */
export function saveSelectionSlot(
  canvasId: string | null | undefined,
  name: string,
  snapshot: SelectionSnapshot | null,
  storage: Storage | null = globalThis.localStorage ?? null,
  now = new Date(),
): SaveSlotResult {
  if (!canvasId || !storage || !snapshot || snapshot.activePixelCount <= 0) return 'empty';
  if (Math.ceil(snapshot.data.length / 3) * 4 > SELECTION_SLOT_MAX_CHARS) return 'too_large';
  const slot: SelectionSlot = {
    id: `slot_${now.getTime().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    name: name.trim().slice(0, 40) || 'Selection',
    savedAt: now.toISOString(),
    snapshot,
  };
  const next = [slot, ...loadSelectionSlots(canvasId, storage)].slice(0, SELECTION_SLOT_LIMIT);
  return persist(canvasId, next, storage) ? 'saved' : 'storage_full';
}

export function deleteSelectionSlot(canvasId: string | null | undefined, id: string, storage: Storage | null = globalThis.localStorage ?? null): boolean {
  if (!canvasId || !storage) return false;
  const next = loadSelectionSlots(canvasId, storage).filter((s) => s.id !== id);
  return persist(canvasId, next, storage);
}

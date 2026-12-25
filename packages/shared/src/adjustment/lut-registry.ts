/**
 * Runtime registry of decoded 3D `.cube` LUTs keyed by their attachment SHA-256 hash.
 * Mirrors `layer-pattern-images`: shared across CPU export/composite and GPU AdjustmentFilter.
 */
import type { CubeLutData } from './cube-lut';

const lutCache = new Map<string, CubeLutData>();
const listeners = new Set<(hash: string) => void>();

export function provideLutData(hash: string, lut: CubeLutData): void {
  lutCache.set(hash, lut);
  for (const fn of listeners) fn(hash);
}

export function getLutData(hash: string | undefined): CubeLutData | null {
  if (!hash) return null;
  return lutCache.get(hash) ?? null;
}

export function hasLutData(hash: string | undefined): boolean {
  return Boolean(hash && lutCache.has(hash));
}

export function subscribeLutData(listener: (hash: string) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function clearLutRegistry(): void {
  lutCache.clear();
}

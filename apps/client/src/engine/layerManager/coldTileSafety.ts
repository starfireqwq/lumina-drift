export type ReheatTileStatus = 'hit' | 'empty' | 'pending_disk' | 'failed';

export function classifyColdTileAccess(
  hasGpu: boolean, coldTile: object | null | undefined,
  swapState: 'resident' | 'swapped' | 'restoring' | 'failed',
): ReheatTileStatus {
  if (hasGpu) return 'hit';
  if (!coldTile) return 'empty';
  if (swapState === 'failed') return 'failed';
  return swapState === 'resident' ? 'hit' : 'pending_disk';
}

export class PendingDiskPatchQueue<TPatch> {
  private layers = new Map<string, Map<string, { expectedCpu: object; patches: TPatch[] }>>();

  enqueue(layerId: string, tileKey: string, expectedCpu: object, patch: TPatch) {
    let layer = this.layers.get(layerId);
    if (!layer) this.layers.set(layerId, layer = new Map());
    const entry = layer.get(tileKey);
    if (entry?.expectedCpu === expectedCpu) entry.patches.push(patch);
    else layer.set(tileKey, { expectedCpu, patches: [patch] });
  }

  takeIfMatching(layerId: string, tileKey: string, cpu: object | null | undefined): TPatch[] {
    const entry = this.layers.get(layerId)?.get(tileKey);
    this.clearTile(layerId, tileKey);
    return entry && entry.expectedCpu === cpu ? entry.patches : [];
  }

  clearTile(layerId: string, tileKey: string) {
    const layer = this.layers.get(layerId);
    if (layer?.delete(tileKey) && !layer.size) this.clearLayer(layerId);
  }

  clearLayer(layerId: string) { this.layers.delete(layerId); }
  hasPending(layerId: string) { return this.layers.has(layerId); }
}

export function collectPrefetchTileCoords(
  centerCol: number, centerRow: number, radiusTiles: number,
  isValid: (col: number, row: number) => boolean, isSwapped: (col: number, row: number) => boolean,
) {
  const coords: Array<{ col: number; row: number }> = [];
  const radius = Math.floor(radiusTiles);
  if (![centerCol, centerRow, radius].every(Number.isSafeInteger)) return coords;
  for (let dy = -radius; dy <= radius; dy++) {
    for (let dx = -radius; dx <= radius; dx++) {
      const col = centerCol + dx, row = centerRow + dy;
      if (isValid(col, row) && isSwapped(col, row)) coords.push({ col, row });
    }
  }
  const distance = ({ col, row }: typeof coords[number]) => (col - centerCol) ** 2 + (row - centerRow) ** 2;
  return coords.sort((a, b) => distance(a) - distance(b));
}

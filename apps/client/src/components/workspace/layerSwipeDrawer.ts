export const LAYER_SWIPE_ACTION_WIDTH = 132;
export const LAYER_SWIPE_OPEN_THRESHOLD = 48;
export const LAYER_SWIPE_LOCK_DX = 14;
export const LAYER_SWIPE_RATIO = 1.35;
const LAYER_SWIPE_FLING_SPEED = 0.35; // Pixels per millisecond.

export function classifyLayerSwipeMove(dx: number, dy: number, wasOpen: boolean): {
  axis: 'idle' | 'horizontal' | 'vertical';
  offsetPx: number;
} {
  const startOffset = wasOpen ? -LAYER_SWIPE_ACTION_WIDTH : 0;
  const absX = Math.abs(dx);
  const absY = Math.abs(dy);
  if (absX >= LAYER_SWIPE_LOCK_DX && absX >= absY * LAYER_SWIPE_RATIO) {
    const offsetPx = Math.max(-LAYER_SWIPE_ACTION_WIDTH, Math.min(0, startOffset + dx));
    return { axis: 'horizontal', offsetPx };
  }
  if (absY >= LAYER_SWIPE_LOCK_DX && absY >= absX * LAYER_SWIPE_RATIO) {
    return { axis: 'vertical', offsetPx: startOffset };
  }
  return { axis: 'idle', offsetPx: startOffset };
}

export function settleLayerSwipe(offsetPx: number, velocityX: number, wasOpen: boolean): boolean {
  if (offsetPx <= -LAYER_SWIPE_ACTION_WIDTH) return true;
  if (offsetPx >= 0) return false;
  if (Math.abs(velocityX) >= LAYER_SWIPE_FLING_SPEED) return velocityX < 0;
  if (wasOpen) return offsetPx < LAYER_SWIPE_OPEN_THRESHOLD - LAYER_SWIPE_ACTION_WIDTH;
  return offsetPx <= -LAYER_SWIPE_OPEN_THRESHOLD;
}

export type SoloVisibilityLayer = { id: string; isVisible: boolean; parentId?: string | null };
export type SoloVisibilityPlan = {
  activeSoloId: string | null;
  snapshot: Record<string, boolean> | null;
  updates: Array<{ id: string; isVisible: boolean }>;
};

export function computeSoloVisibilityPlan(
  layers: readonly SoloVisibilityLayer[],
  targetId: string,
  activeSoloId: string | null,
  snapshot: Record<string, boolean> | null,
): SoloVisibilityPlan {
  const updates: SoloVisibilityPlan['updates'] = [];
  if (activeSoloId === targetId && snapshot) {
    for (const { id, isVisible } of layers) {
      if (Object.prototype.hasOwnProperty.call(snapshot, id) && snapshot[id] !== isVisible) {
        updates.push({ id, isVisible: snapshot[id] });
      }
    }
    return { activeSoloId: null, snapshot: null, updates };
  }

  const byId = new Map(layers.map(layer => [layer.id, layer]));
  let ancestor = byId.get(targetId);
  if (!ancestor) return { activeSoloId, snapshot, updates };

  const visibleIds = new Set<string>();
  while (ancestor && !visibleIds.has(ancestor.id)) {
    visibleIds.add(ancestor.id);
    ancestor = ancestor.parentId == null ? undefined : byId.get(ancestor.parentId);
  }

  for (const layer of layers) {
    const isVisible = visibleIds.has(layer.id);
    if (isVisible !== layer.isVisible) updates.push({ id: layer.id, isVisible });
  }
  const baseSnapshot = snapshot ?? Object.fromEntries(layers.map(layer => [layer.id, layer.isVisible]));
  return { activeSoloId: targetId, snapshot: baseSnapshot, updates };
}

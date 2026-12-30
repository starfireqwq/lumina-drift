import type { CanvasModel } from '@atelier/shared';

export const GALLERY_LONG_PRESS_MS = 450;
const MOVE_LIMIT_PX = 10;

export function createGalleryLongPress() {
  let pending: { pointerId: number; x: number; y: number; timer: ReturnType<typeof setTimeout> } | undefined;

  function cancel(pointerId?: number) {
    if (!pending || (pointerId !== undefined && pending.pointerId !== pointerId)) return;
    clearTimeout(pending.timer);
    pending = undefined;
  }

  return {
    start(pointerId: number, x: number, y: number, open: () => void) {
      cancel();
      const timer = setTimeout(() => {
        pending = undefined;
        open();
      }, GALLERY_LONG_PRESS_MS);
      pending = { pointerId, x, y, timer };
    },
    move(pointerId: number, x: number, y: number) {
      if (pending?.pointerId === pointerId && Math.hypot(x - pending.x, y - pending.y) > MOVE_LIMIT_PX) cancel(pointerId);
    },
    cancel,
  };
}

export function clampGalleryMenu(x: number, y: number, width: number, height: number, viewportWidth: number, viewportHeight: number) {
  const margin = 8;
  return {
    left: Math.max(margin, Math.min(x, viewportWidth - width - margin)),
    top: Math.max(margin, Math.min(y, viewportHeight - height - margin)),
  };
}

export type GalleryCanvasChange = { added: CanvasModel } | { removed: string };

export function applyGalleryCanvasChange(list: CanvasModel[], change: GalleryCanvasChange): CanvasModel[] {
  if ('removed' in change) return list.filter(({ id }) => id !== change.removed);
  return [change.added, ...list.filter(({ id }) => id !== change.added.id)];
}

export async function runGalleryChanges<T>(
  items: readonly T[],
  changeOne: (item: T) => Promise<GalleryCanvasChange>,
  onChange: (change: GalleryCanvasChange) => void,
  onProgress: (done: number) => void,
): Promise<unknown[]> {
  const errors: unknown[] = [];
  for (const [index, item] of items.entries()) {
    try {
      onChange(await changeOne(item));
    } catch (error) {
      errors.push(error);
    }
    onProgress(index + 1);
  }
  return errors;
}

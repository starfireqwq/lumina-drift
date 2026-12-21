/**
 * On-Canvas Pin Reference Images Engine & Store (M7.1)
 *
 * Manages multiple standalone reference images pinned freely anywhere around or over
 * the main canvas (including the outer gray pasteboard), moving/zooming with the canvas
 * viewport while never occupying layers or participating in exports.
 *
 * Key guarantees:
 * - Lossless original-resolution persistence via IndexedDB (zero downscaling or JPEG degradation).
 * - Strict viewport safety clamping (`clampPinRefToViewport`) so a dragged card can NEVER be lost
 *   outside the visible window edge.
 * - One-click `recallAllToViewport` brings any off-screen cards neatly back into view.
 * - Project `.lumina` serialization helpers (`exportPinRefsPayload` / `importPinRefsPayload`).
 */

export interface PinRefCrop {
  top: number;    // 0..0.45
  right: number;  // 0..0.45
  bottom: number; // 0..0.45
  left: number;   // 0..0.45
}

export interface CanvasPinRefItem {
  id: string;
  canvasId: string;
  title: string;
  /** Original full-resolution lossless data URL (PNG/WebP/JPEG/etc.) */
  dataUrl: string;
  naturalWidth: number;
  naturalHeight: number;
  /** Position in canvas world coordinates (can be negative or beyond canvas width/height) */
  x: number;
  y: number;
  /** Display width in canvas world px (height follows natural aspect ratio) */
  width: number;
  /** Rotation in degrees (-180..180) */
  rotation: number;
  /** Opacity 0.1..1 */
  opacity: number;
  grayscale: boolean;
  flipX: boolean;
  locked: boolean;
  crop: PinRefCrop;
  zIndex: number;
  createdAt: number;
}

export interface ViewportTransformLike {
  x: number;
  y: number;
  zoom: number;
  rotation?: number;
}

export const DEFAULT_PIN_REF_CROP: PinRefCrop = { top: 0, right: 0, bottom: 0, left: 0 };

const clamp = (v: number, lo: number, hi: number): number =>
  Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : lo;

export function pinRefDisplayHeight(item: Pick<CanvasPinRefItem, 'width' | 'naturalWidth' | 'naturalHeight'>): number {
  const aspect = Math.max(0.05, item.naturalHeight / Math.max(1, item.naturalWidth));
  return Math.max(32, item.width * aspect);
}

/**
 * Clamps a pinned reference image's canvas-world `(x, y)` so that at least `minVisiblePx`
 * of its on-screen bounding box stays inside the visible viewport container `[0..viewW] x [0..viewH]`.
 * Guarantees no reference image can ever be dragged off-screen and become unrecoverable.
 */
export function clampPinRefToViewport(
  x: number,
  y: number,
  widthWorld: number,
  heightWorld: number,
  viewport: ViewportTransformLike,
  viewW: number,
  viewH: number,
  minVisiblePx = 64,
): { x: number; y: number; clamped: boolean } {
  const zoom = Math.max(0.02, viewport.zoom || 1);
  if (!(viewW > 40) || !(viewH > 40)) {
    return { x, y, clamped: false };
  }
  const screenW = widthWorld * zoom;
  const screenH = heightWorld * zoom;
  const keepX = Math.min(minVisiblePx, Math.max(28, screenW * 0.45), viewW * 0.35);
  const keepY = Math.min(minVisiblePx, Math.max(28, screenH * 0.45), viewH * 0.35);

  const sx = x * zoom + viewport.x;
  const sy = y * zoom + viewport.y;

  const minSx = -screenW + keepX;
  const maxSx = viewW - keepX;
  const minSy = Math.max(-screenH + keepY, -28); // keep top handle bar reachable
  const maxSy = viewH - keepY;

  const clampedSx = Math.max(minSx, Math.min(maxSx, sx));
  const clampedSy = Math.max(minSy, Math.min(maxSy, sy));
  const clamped = Math.abs(clampedSx - sx) > 0.5 || Math.abs(clampedSy - sy) > 0.5;
  return {
    x: (clampedSx - viewport.x) / zoom,
    y: (clampedSy - viewport.y) / zoom,
    clamped,
  };
}

/**
 * Checks whether a pinned reference card is currently reachable inside the viewport.
 */
export function isPinRefVisibleInViewport(
  item: Pick<CanvasPinRefItem, 'x' | 'y' | 'width' | 'naturalWidth' | 'naturalHeight'>,
  viewport: ViewportTransformLike,
  viewW: number,
  viewH: number,
  minVisiblePx = 40,
): boolean {
  const zoom = Math.max(0.02, viewport.zoom || 1);
  const hWorld = pinRefDisplayHeight(item);
  const sx = item.x * zoom + viewport.x;
  const sy = item.y * zoom + viewport.y;
  const sw = item.width * zoom;
  const sh = hWorld * zoom;
  return (
    sx + sw >= minVisiblePx &&
    sx <= viewW - minVisiblePx &&
    sy + sh >= minVisiblePx &&
    sy <= viewH - minVisiblePx
  );
}

/**
 * Recalls all pinned references for a canvas neatly into the visible viewport area
 * (arranged cleanly along the left/right edges so nothing overlaps the center drawing).
 */
export function computeRecalledPinRefPositions(
  items: readonly CanvasPinRefItem[],
  viewport: ViewportTransformLike,
  viewW: number,
  viewH: number,
): Array<{ id: string; x: number; y: number }> {
  const zoom = Math.max(0.02, viewport.zoom || 1);
  const safeW = Math.max(240, viewW);
  const safeH = Math.max(200, viewH);
  return items.map((item, idx) => {
    const hWorld = pinRefDisplayHeight(item);
    const col = idx % 2;
    const row = Math.floor(idx / 2);
    const targetScreenX = col === 0 ? 32 : Math.max(40, safeW - Math.min(item.width * zoom, safeW * 0.35) - 32);
    const targetScreenY = 48 + (row * 44) % Math.max(80, safeH - 160);
    const rawX = (targetScreenX - viewport.x) / zoom;
    const rawY = (targetScreenY - viewport.y) / zoom;
    const safe = clampPinRefToViewport(rawX, rawY, item.width, hWorld, viewport, safeW, safeH, 64);
    return { id: item.id, x: safe.x, y: safe.y };
  });
}

export function normalizePinRefItem(raw: Partial<CanvasPinRefItem>, fallbackCanvasId: string): CanvasPinRefItem | null {
  if (!raw || typeof raw.dataUrl !== 'string' || !raw.dataUrl.startsWith('data:image/')) return null;
  const crop = raw.crop ?? DEFAULT_PIN_REF_CROP;
  return {
    id: typeof raw.id === 'string' && raw.id ? raw.id : `pinref_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    canvasId: typeof raw.canvasId === 'string' && raw.canvasId ? raw.canvasId : fallbackCanvasId,
    title: typeof raw.title === 'string' && raw.title.trim() ? raw.title.trim().slice(0, 80) : 'Reference',
    dataUrl: raw.dataUrl,
    naturalWidth: Math.max(1, Math.round(Number(raw.naturalWidth) || 256)),
    naturalHeight: Math.max(1, Math.round(Number(raw.naturalHeight) || 256)),
    x: Number.isFinite(raw.x) ? Number(raw.x) : 40,
    y: Number.isFinite(raw.y) ? Number(raw.y) : 40,
    width: clamp(Number(raw.width) || 320, 64, 4096),
    rotation: clamp(Number(raw.rotation) || 0, -180, 180),
    opacity: clamp(raw.opacity ?? 1, 0.1, 1),
    grayscale: Boolean(raw.grayscale),
    flipX: Boolean(raw.flipX),
    locked: Boolean(raw.locked),
    crop: {
      top: clamp(crop.top ?? 0, 0, 0.45),
      right: clamp(crop.right ?? 0, 0, 0.45),
      bottom: clamp(crop.bottom ?? 0, 0, 0.45),
      left: clamp(crop.left ?? 0, 0, 0.45),
    },
    zIndex: Number.isFinite(raw.zIndex) ? Number(raw.zIndex) : 1,
    createdAt: Number.isFinite(raw.createdAt) ? Number(raw.createdAt) : Date.now(),
  };
}

// --- IndexedDB Lossless Persistence Store ---

const DB_NAME = 'lumina_canvas_pin_refs_v1';
const STORE_NAME = 'pin_refs';

let dbPromise: Promise<IDBDatabase | null> | null = null;
function openPinRefDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  if (!dbPromise) {
    dbPromise = new Promise((resolve) => {
      try {
        const req = indexedDB.open(DB_NAME, 1);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(STORE_NAME)) {
            db.createObjectStore(STORE_NAME, { keyPath: 'id' });
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  }
  return dbPromise;
}

async function idbPutItem(item: CanvasPinRefItem): Promise<void> {
  const db = await openPinRefDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(item);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

async function idbDeleteItem(id: string): Promise<void> {
  const db = await openPinRefDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

async function idbLoadCanvasItems(canvasId: string): Promise<CanvasPinRefItem[]> {
  const db = await openPinRefDb();
  if (!db) return [];
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).getAll();
      req.onsuccess = () => {
        const all = Array.isArray(req.result) ? req.result : [];
        const matched = all
          .filter((entry) => entry && entry.canvasId === canvasId)
          .map((entry) => normalizePinRefItem(entry, canvasId))
          .filter((x): x is CanvasPinRefItem => Boolean(x))
          .sort((a, b) => a.zIndex - b.zIndex);
        resolve(matched);
      };
      req.onerror = () => resolve([]);
    } catch {
      resolve([]);
    }
  });
}

export interface CanvasPinRefsSnapshot {
  canvasId: string;
  items: CanvasPinRefItem[];
  visible: boolean;
  selectedId: string | null;
}

class CanvasPinRefStore {
  private snapshot: CanvasPinRefsSnapshot = {
    canvasId: '',
    items: [],
    visible: true,
    selectedId: null,
  };
  private listeners = new Set<() => void>();

  public getSnapshot = (): CanvasPinRefsSnapshot => this.snapshot;

  public subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  private emit(next: CanvasPinRefsSnapshot) {
    this.snapshot = next;
    for (const l of this.listeners) l();
  }

  public async loadForCanvas(canvasId: string): Promise<CanvasPinRefItem[]> {
    if (!canvasId) return [];
    const items = await idbLoadCanvasItems(canvasId);
    this.emit({
      canvasId,
      items,
      visible: true,
      selectedId: null,
    });
    return items;
  }

  public setVisible(visible: boolean) {
    this.emit({ ...this.snapshot, visible });
  }

  public toggleVisible() {
    this.setVisible(!this.snapshot.visible);
  }

  public select(id: string | null) {
    if (this.snapshot.selectedId === id) return;
    if (!id) {
      this.emit({ ...this.snapshot, selectedId: null });
      return;
    }
    const maxZ = this.snapshot.items.reduce((m, it) => Math.max(m, it.zIndex), 0);
    const items = this.snapshot.items.map((it) =>
      it.id === id ? { ...it, zIndex: maxZ + 1 } : it,
    );
    const raised = items.find((it) => it.id === id);
    if (raised) void idbPutItem(raised);
    this.emit({ ...this.snapshot, items, selectedId: id });
  }

  public addItem(
    canvasId: string,
    input: {
      title: string;
      dataUrl: string;
      naturalWidth: number;
      naturalHeight: number;
      x: number;
      y: number;
      width?: number;
    },
  ): CanvasPinRefItem {
    const maxZ = this.snapshot.items.reduce((m, it) => Math.max(m, it.zIndex), 0);
    const initialW = input.width ?? Math.min(480, Math.max(180, input.naturalWidth));
    const item: CanvasPinRefItem = {
      id: `pinref_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      canvasId,
      title: input.title || 'Reference',
      dataUrl: input.dataUrl,
      naturalWidth: Math.max(1, input.naturalWidth),
      naturalHeight: Math.max(1, input.naturalHeight),
      x: input.x,
      y: input.y,
      width: initialW,
      rotation: 0,
      opacity: 1,
      grayscale: false,
      flipX: false,
      locked: false,
      crop: { ...DEFAULT_PIN_REF_CROP },
      zIndex: maxZ + 1,
      createdAt: Date.now(),
    };
    const items = [...this.snapshot.items, item];
    void idbPutItem(item);
    this.emit({ canvasId, items, visible: true, selectedId: item.id });
    return item;
  }

  public updateItem(id: string, patch: Partial<CanvasPinRefItem>) {
    let updated: CanvasPinRefItem | null = null;
    const items = this.snapshot.items.map((it) => {
      if (it.id !== id) return it;
      updated = {
        ...it,
        ...patch,
        crop: patch.crop ? { ...it.crop, ...patch.crop } : it.crop,
      };
      return updated;
    });
    if (!updated) return;
    void idbPutItem(updated);
    this.emit({ ...this.snapshot, items });
  }

  public removeItem(id: string) {
    const items = this.snapshot.items.filter((it) => it.id !== id);
    void idbDeleteItem(id);
    this.emit({
      ...this.snapshot,
      items,
      selectedId: this.snapshot.selectedId === id ? null : this.snapshot.selectedId,
    });
  }

  public recallAllToViewport(viewport: ViewportTransformLike, viewW: number, viewH: number) {
    const nextPositions = computeRecalledPinRefPositions(this.snapshot.items, viewport, viewW, viewH);
    const byId = new Map(nextPositions.map((p) => [p.id, p]));
    const items = this.snapshot.items.map((it) => {
      const pos = byId.get(it.id);
      if (!pos) return it;
      const moved = { ...it, x: pos.x, y: pos.y };
      void idbPutItem(moved);
      return moved;
    });
    this.emit({ ...this.snapshot, items, visible: true });
  }

  public exportPayload(): CanvasPinRefItem[] {
    return this.snapshot.items.map((it) => ({ ...it, crop: { ...it.crop } }));
  }

  public importPayload(canvasId: string, rawList: unknown): CanvasPinRefItem[] {
    const list = Array.isArray(rawList)
      ? rawList
          .map((r) => normalizePinRefItem(r as Partial<CanvasPinRefItem>, canvasId))
          .filter((x): x is CanvasPinRefItem => Boolean(x))
      : [];
    for (const item of list) void idbPutItem(item);
    this.emit({ canvasId, items: list, visible: true, selectedId: null });
    return list;
  }

  public clearInMemory() {
    this.emit({ canvasId: '', items: [], visible: true, selectedId: null });
  }
}

export const canvasPinRefStore = new CanvasPinRefStore();

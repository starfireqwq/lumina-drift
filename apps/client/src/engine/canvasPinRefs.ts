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
 * - Project `.lumina` serialization helpers (`exportPayload` / `importPayload`).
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
  /** Optional link back to the SubView panel item when switched from floating/pop-out mode */
  sourceSubViewId?: string;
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

const newPinRefId = () => `pinref_${crypto.randomUUID()}`;

export function normalizePinRefItem(raw: Partial<CanvasPinRefItem>, fallbackCanvasId: string): CanvasPinRefItem | null {
  if (!raw || typeof raw.dataUrl !== 'string' || !raw.dataUrl.startsWith('data:image/')) return null;
  const crop = raw.crop ?? DEFAULT_PIN_REF_CROP;
  return {
    id: typeof raw.id === 'string' && raw.id ? raw.id : newPinRefId(),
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
    ...(typeof raw.sourceSubViewId === 'string' && raw.sourceSubViewId
      ? { sourceSubViewId: raw.sourceSubViewId }
      : {}),
  };
}

// --- IndexedDB Lossless Persistence Store ---
// Pictures and placement are kept apart: moving a card must not rewrite a picture of many megabytes

const DB_NAME = 'lumina_canvas_pin_refs_v1';
const STORE_NAME = 'pin_refs';
const IMAGE_STORE = 'pin_ref_images';
/** Moves are saved once the card has rested this long */
const SAVE_DELAY_MS = 250;

let dbPromise: Promise<IDBDatabase | null> | null = null;
function openPinRefDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  dbPromise ??= new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, 2);
      req.onupgradeneeded = () => {
        const db = req.result;
        const items = db.objectStoreNames.contains(STORE_NAME)
          ? req.transaction!.objectStore(STORE_NAME)
          : db.createObjectStore(STORE_NAME, { keyPath: 'id' });
        if (!items.indexNames.contains('canvasId')) items.createIndex('canvasId', 'canvasId');
        if (db.objectStoreNames.contains(IMAGE_STORE)) return;
        const images = db.createObjectStore(IMAGE_STORE, { keyPath: 'id' });
        // Version 1 kept the picture inside the card
        const cards = items.openCursor();
        cards.onsuccess = () => {
          const cursor = cards.result;
          if (!cursor) return;
          const { dataUrl, ...card } = cursor.value as CanvasPinRefItem;
          if (dataUrl) {
            images.put({ id: card.id, dataUrl });
            cursor.update(card);
          }
          cursor.continue();
        };
      };
      req.onsuccess = () => {
        // Lets a newer version of the app in another window upgrade
        req.result.onversionchange = () => { req.result.close(); dbPromise = null; };
        resolve(req.result);
      };
      req.onerror = () => { dbPromise = null; resolve(null); };
    } catch {
      dbPromise = null;
      resolve(null);
    }
  });
  return dbPromise;
}

/** Runs one transaction over both stores; false when it could not be saved */
async function writePinRefs(run: (cards: IDBObjectStore, images: IDBObjectStore) => void): Promise<boolean> {
  const db = await openPinRefDb();
  if (!db) return false;
  return new Promise((resolve) => {
    const failed = (error: unknown) => {
      console.warn('[pin-refs] Could not save the pinned pictures:', error);
      resolve(false);
    };
    try {
      const tx = db.transaction([STORE_NAME, IMAGE_STORE], 'readwrite');
      tx.oncomplete = () => resolve(true);
      tx.onerror = tx.onabort = () => failed(tx.error);
      run(tx.objectStore(STORE_NAME), tx.objectStore(IMAGE_STORE));
    } catch (error) {
      failed(error);
    }
  });
}

const putCards = (items: readonly CanvasPinRefItem[]) => writePinRefs((cards) => {
  for (const { dataUrl: _picture, ...card } of items) cards.put(card);
});

const putWithPictures = (items: readonly CanvasPinRefItem[]) => writePinRefs((cards, images) => {
  for (const { dataUrl, ...card } of items) {
    cards.put(card);
    images.put({ id: card.id, dataUrl });
  }
});

async function idbLoadCanvasItems(canvasId: string): Promise<CanvasPinRefItem[]> {
  const db = await openPinRefDb();
  if (!db) return [];
  return new Promise((resolve) => {
    try {
      const tx = db.transaction([STORE_NAME, IMAGE_STORE], 'readonly');
      const found: CanvasPinRefItem[] = [];
      const cards = tx.objectStore(STORE_NAME).index('canvasId').getAll(canvasId);
      cards.onsuccess = () => {
        for (const card of cards.result as Partial<CanvasPinRefItem>[]) {
          const image = tx.objectStore(IMAGE_STORE).get(card.id!);
          image.onsuccess = () => {
            const item = normalizePinRefItem({ ...card, dataUrl: image.result?.dataUrl }, canvasId);
            if (item) found.push(item);
          };
        }
      };
      tx.oncomplete = () => resolve(found.sort((a, b) => a.zIndex - b.zIndex));
      tx.onerror = tx.onabort = () => resolve([]);
    } catch {
      resolve([]);
    }
  });
}

/** Copies for another canvas: with the old ids, two projects would write over each other's pictures */
function pinRefsForCanvas(list: unknown, canvasId: string): CanvasPinRefItem[] {
  if (!Array.isArray(list)) return [];
  return list.flatMap((raw: Partial<CanvasPinRefItem>) =>
    normalizePinRefItem({ ...raw, id: undefined, canvasId }, canvasId) ?? []);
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
  private unsaved = new Set<string>();
  private wanted = '';
  private saveTimer: ReturnType<typeof setTimeout> | undefined;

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
    await this.flush();
    this.wanted = canvasId;
    const items = await idbLoadCanvasItems(canvasId);
    if (this.wanted !== canvasId) return items; // another canvas was opened meanwhile
    if (!items.length && this.snapshot.canvasId === canvasId) return this.snapshot.items; // could not be saved here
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
    if (raised) this.saveSoon(id);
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
      rotation?: number;
      opacity?: number;
      grayscale?: boolean;
      flipX?: boolean;
      sourceSubViewId?: string;
    },
  ): CanvasPinRefItem {
    const maxZ = this.snapshot.items.reduce((m, it) => Math.max(m, it.zIndex), 0);
    const initialW = input.width ?? Math.min(480, Math.max(180, input.naturalWidth));
    const item: CanvasPinRefItem = {
      id: newPinRefId(),
      canvasId,
      title: input.title || 'Reference',
      dataUrl: input.dataUrl,
      naturalWidth: Math.max(1, input.naturalWidth),
      naturalHeight: Math.max(1, input.naturalHeight),
      x: input.x,
      y: input.y,
      width: initialW,
      rotation: clamp(Number(input.rotation) || 0, -180, 180),
      opacity: clamp(input.opacity ?? 1, 0.1, 1),
      grayscale: Boolean(input.grayscale),
      flipX: Boolean(input.flipX),
      locked: false,
      crop: { ...DEFAULT_PIN_REF_CROP },
      zIndex: maxZ + 1,
      createdAt: Date.now(),
      ...(input.sourceSubViewId ? { sourceSubViewId: input.sourceSubViewId } : {}),
    };
    const items = [...(this.snapshot.canvasId === canvasId ? this.snapshot.items : []), item];
    void putWithPictures([item]);
    this.emit({ canvasId, items, visible: true, selectedId: item.id });
    return item;
  }

  public upsertFromSubView(
    canvasId: string,
    input: {
      existingPinRefId?: string;
      sourceSubViewId: string;
      title: string;
      dataUrl: string;
      naturalWidth: number;
      naturalHeight: number;
      x: number;
      y: number;
      width?: number;
      rotation?: number;
      opacity?: number;
      grayscale?: boolean;
      flipX?: boolean;
    },
  ): CanvasPinRefItem {
    const currentItems = this.snapshot.canvasId === canvasId ? this.snapshot.items : [];
    const existing = currentItems.find(
      (it) => (input.existingPinRefId && it.id === input.existingPinRefId) || it.sourceSubViewId === input.sourceSubViewId,
    );
    if (existing) {
      const maxZ = currentItems.reduce((m, it) => Math.max(m, it.zIndex), 0);
      const updated: CanvasPinRefItem = {
        ...existing,
        sourceSubViewId: input.sourceSubViewId,
        grayscale: input.grayscale !== undefined ? Boolean(input.grayscale) : existing.grayscale,
        flipX: input.flipX !== undefined ? Boolean(input.flipX) : existing.flipX,
        rotation: input.rotation !== undefined ? clamp(Number(input.rotation) || 0, -180, 180) : existing.rotation,
        opacity: input.opacity !== undefined ? clamp(Number(input.opacity), 0.1, 1) : existing.opacity,
        zIndex: maxZ + 1,
      };
      const items = currentItems.map((it) => (it.id === existing.id ? updated : it));
      this.saveSoon(existing.id);
      this.emit({ canvasId, items, visible: true, selectedId: existing.id });
      return updated;
    }
    return this.addItem(canvasId, {
      title: input.title,
      dataUrl: input.dataUrl,
      naturalWidth: input.naturalWidth,
      naturalHeight: input.naturalHeight,
      x: input.x,
      y: input.y,
      width: input.width,
      rotation: input.rotation,
      opacity: input.opacity,
      grayscale: input.grayscale,
      flipX: input.flipX,
      sourceSubViewId: input.sourceSubViewId,
    });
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
    this.saveSoon(id);
    this.emit({ ...this.snapshot, items });
  }

  public removeItem(id: string) {
    const items = this.snapshot.items.filter((it) => it.id !== id);
    this.unsaved.delete(id);
    void writePinRefs((cards, images) => { cards.delete(id); images.delete(id); });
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
      this.saveSoon(it.id);
      return moved;
    });
    this.emit({ ...this.snapshot, items, visible: true });
  }

  private saveSoon(id: string) {
    this.unsaved.add(id);
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => void this.flush(), SAVE_DELAY_MS);
  }

  /** Saves moved or changed cards now (a drag ended, the canvas is closing) */
  public async flush(): Promise<void> {
    clearTimeout(this.saveTimer);
    const items = this.snapshot.items.filter(({ id }) => this.unsaved.has(id));
    this.unsaved.clear();
    if (items.length) await putCards(items);
  }

  /** What a project file keeps; also right for a canvas that is not the one on screen */
  public async exportPayload(canvasId: string): Promise<CanvasPinRefItem[]> {
    const items = this.snapshot.canvasId === canvasId ? this.snapshot.items : await idbLoadCanvasItems(canvasId);
    return items.map((it) => ({ ...it, crop: { ...it.crop } }));
  }

  /** Puts a project file's pinned pictures on the canvas it was opened as; resolves once they are saved */
  public async importPayload(canvasId: string, rawList: unknown): Promise<CanvasPinRefItem[]> {
    const list = pinRefsForCanvas(rawList, canvasId);
    if (!list.length) return list;
    const saved = await putWithPictures(list);
    // Without storage they still show until the app closes
    if (!saved || this.snapshot.canvasId === canvasId) this.emit({ canvasId, items: list, visible: true, selectedId: null });
    return list;
  }

  public async copyCanvas(fromId: string, toId: string): Promise<void> {
    await this.importPayload(toId, await this.exportPayload(fromId));
  }

  public async deleteCanvas(canvasId: string): Promise<void> {
    const ids = (await idbLoadCanvasItems(canvasId)).map(({ id }) => id);
    if (ids.length) await writePinRefs((cards, images) => { for (const id of ids) { cards.delete(id); images.delete(id); } });
  }

  public clearInMemory() {
    this.emit({ canvasId: '', items: [], visible: true, selectedId: null });
  }
}

export const canvasPinRefStore = new CanvasPinRefStore();
if (typeof window !== 'undefined') window.addEventListener?.('pagehide', () => void canvasPinRefStore.flush());

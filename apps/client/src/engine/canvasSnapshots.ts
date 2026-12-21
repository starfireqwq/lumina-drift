/**
 * v1.9.0 M4 — Non-Destructive Canvas Snapshots (畫布快照) Store
 *
 * Captures named point-in-time snapshots of the canvas layers (active + visible raster layers)
 * alongside a composite preview thumbnail for side-by-side split comparison and one-click restore.
 */

export const MAX_CANVAS_SNAPSHOTS = 16;

export interface SnapshotLayerPixels {
  layerId: string;
  layerName: string;
  width: number;
  height: number;
  rgba: Uint8Array;
}

export interface CanvasSnapshotEntry {
  id: string;
  canvasId: string;
  name: string;
  createdAt: number;
  width: number;
  height: number;
  /** Composite preview image DataURL (PNG/WebP) for gallery cards & split compare */
  previewDataUrl: string;
  layers: SnapshotLayerPixels[];
}

class CanvasSnapshotStore {
  private snapshotsByCanvas = new Map<string, CanvasSnapshotEntry[]>();
  private listeners = new Set<() => void>();
  private rev = 0;

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  };

  getRevision = (): number => this.rev;

  private emit() {
    this.rev += 1;
    this.listeners.forEach((fn) => fn());
  }

  list(canvasId: string): readonly CanvasSnapshotEntry[] {
    return this.snapshotsByCanvas.get(canvasId) ?? [];
  }

  capture(entry: Omit<CanvasSnapshotEntry, 'id' | 'createdAt'>): CanvasSnapshotEntry {
    const id = `snap_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
    const created: CanvasSnapshotEntry = {
      ...entry,
      id,
      createdAt: Date.now(),
      layers: entry.layers.map((l) => ({
        ...l,
        rgba: new Uint8Array(l.rgba),
      })),
    };
    const prev = this.snapshotsByCanvas.get(entry.canvasId) ?? [];
    const next = [created, ...prev].slice(0, MAX_CANVAS_SNAPSHOTS);
    this.snapshotsByCanvas.set(entry.canvasId, next);
    this.emit();
    return created;
  }

  rename(canvasId: string, snapshotId: string, name: string): boolean {
    const trimmed = name.trim().slice(0, 60);
    if (!trimmed) return false;
    const prev = this.snapshotsByCanvas.get(canvasId);
    if (!prev) return false;
    let changed = false;
    const next = prev.map((item) => {
      if (item.id !== snapshotId) return item;
      changed = true;
      return { ...item, name: trimmed };
    });
    if (changed) {
      this.snapshotsByCanvas.set(canvasId, next);
      this.emit();
    }
    return changed;
  }

  remove(canvasId: string, snapshotId: string): boolean {
    const prev = this.snapshotsByCanvas.get(canvasId);
    if (!prev) return false;
    const next = prev.filter((item) => item.id !== snapshotId);
    if (next.length === prev.length) return false;
    this.snapshotsByCanvas.set(canvasId, next);
    this.emit();
    return true;
  }

  clear(canvasId: string): void {
    if (!this.snapshotsByCanvas.has(canvasId)) return;
    this.snapshotsByCanvas.delete(canvasId);
    this.emit();
  }
}

export const canvasSnapshotStore = new CanvasSnapshotStore();

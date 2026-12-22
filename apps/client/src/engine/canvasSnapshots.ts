/**
 * v1.9.0 M4 — Non-Destructive Canvas Snapshots (畫布快照) Store
 *
 * Captures named point-in-time snapshots of the canvas layers (active + visible raster layers)
 * alongside a composite preview thumbnail for side-by-side split comparison and one-click restore.
 *
 * Layers are kept as the compressed tiles that hold paint, and a tile that did not change since an
 * earlier snapshot is shared with it, so sixteen snapshots of a big canvas stay small.
 */
import { compressTileBuffer, type TileData } from '@atelier/shared';

export const MAX_CANVAS_SNAPSHOTS = 16;

export interface SnapshotLayer {
  layerId: string;
  layerName: string;
  /** Only the tiles with paint; every other tile was empty */
  tiles: TileData[];
}

const tileKey = (t: Pick<TileData, 'col' | 'row'>) => `${t.col},${t.row}`;

export function sameTile(a: TileData, b: TileData): boolean {
  if (a === b) return true;
  if (a.width !== b.width || a.height !== b.height || a.compression !== b.compression) return false;
  if (typeof a.data === 'string' || typeof b.data === 'string') return a.data === b.data;
  if (a.data.length !== b.data.length) return false;
  for (let i = 0; i < a.data.length; i++) if (a.data[i] !== b.data[i]) return false;
  return true;
}

/** What to write to bring a layer from `now` back to `kept`: changed tiles, and blanks over paint added since */
export function tilesToRestore(kept: readonly TileData[], now: readonly TileData[]): TileData[] {
  const current = new Map(now.map((t) => [tileKey(t), t]));
  const out: TileData[] = [];
  for (const tile of kept) {
    const live = current.get(tileKey(tile));
    current.delete(tileKey(tile));
    if (!live || !sameTile(tile, live)) out.push(tile);
  }
  for (const { col, row, width, height } of current.values()) {
    const { compression, data } = compressTileBuffer(new Uint8Array(width * height * 4), 'lz4');
    out.push({ col, row, width, height, compression, data, byteLength: data.byteLength });
  }
  return out;
}

export interface CanvasSnapshotEntry {
  id: string;
  canvasId: string;
  name: string;
  createdAt: number;
  width: number;
  height: number;
  tileSize: number;
  /** Composite preview image DataURL (PNG/WebP) for gallery cards & split compare */
  previewDataUrl: string;
  layers: SnapshotLayer[];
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
    const prev = this.snapshotsByCanvas.get(entry.canvasId) ?? [];
    const created: CanvasSnapshotEntry = {
      ...entry,
      id,
      createdAt: Date.now(),
      layers: entry.layers.map((l) => {
        const older = prev.map((s) => s.layers.find((o) => o.layerId === l.layerId)).find(Boolean);
        const known = new Map(older?.tiles.map((t) => [tileKey(t), t]));
        return {
          ...l,
          tiles: l.tiles.map((t) => {
            const same = known.get(tileKey(t));
            if (same && sameTile(same, t)) return same;
            return typeof t.data === 'string' ? { ...t } : { ...t, data: t.data.slice() };
          }),
        };
      }),
    };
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

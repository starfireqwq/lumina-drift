import { DEFAULT_TILE_SIZE, compressTileBuffer, decompressTileBuffer, type LayerModel, type TileData, type VectorStroke } from '@atelier/shared';
import { isQuotaExceededError } from './offlineStore';

const DB_NAME = 'lumina_clipboard_v1';
const STORE = 'clipboard';
const LAYER_ID = 'layer_clipboard';
const SELECTION_ID = 'selection_clipboard';
const LEGACY_KEY = 'atelier_layer_clipboard';
const TILES_PER_BATCH = 8;

export interface CopiedLayer {
  model: LayerModel;
  tiles: TileData[];
  mask?: { model: LayerModel; tiles: TileData[] };
  strokes?: VectorStroke[];
  children: CopiedLayer[];
}

export type LayerClipboard = { items: CopiedLayer[]; width: number; height: number };
export type SelectionClipboard = { width: number; height: number; x: number; y: number; rgba: Uint8Array };
type StoredSelection = Omit<SelectionClipboard, 'rgba'> & { tiles: CompressedTile[] };
type ClipboardSaveResult = { persisted: boolean; quotaExceeded: boolean };
type CompressedTile = TileData & { compression: 'lz4'; data: Uint8Array };

function removeLegacyLayer(): void {
  try { globalThis.localStorage?.removeItem(LEGACY_KEY); } catch { /* Storage may be disabled. */ }
}

function decodeBase64(value: string): Uint8Array {
  return Uint8Array.from(atob(value), (char) => char.charCodeAt(0));
}

function readLegacyLayer(): LayerClipboard | null {
  try {
    const json = globalThis.localStorage?.getItem(LEGACY_KEY);
    return json ? JSON.parse(json, (_key, value) => (typeof value?.b64 === 'string' ? decodeBase64(value.b64) : value)) : null;
  } catch {
    return null;
  } finally {
    removeLegacyLayer();
  }
}

function packTile(tile: TileData): CompressedTile {
  const bytes = typeof tile.data === 'string' ? decodeBase64(tile.data.split(',').pop()!) : tile.data;
  const packed = tile.compression === 'lz4' ? { compression: 'lz4', data: bytes } : compressTileBuffer(bytes, 'lz4');
  if (packed.compression !== 'lz4') throw new Error('LZ4 tile compression failed');
  const data = new Uint8Array(packed.data);
  return { ...tile, compression: 'lz4', data, byteLength: data.byteLength };
}

const yieldToUI = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

async function packLayers(layers: CopiedLayer[]): Promise<CopiedLayer[]> {
  const packed: CopiedLayer[] = [];
  for (const layer of layers) {
    const tiles = await packLayerTiles(layer.tiles);
    const mask = layer.mask && { ...layer.mask, tiles: await packLayerTiles(layer.mask.tiles) };
    const children = await packLayers(layer.children);
    packed.push({ ...layer, tiles, mask, children });
  }
  return packed;
}

async function packLayerTiles(tiles: TileData[]): Promise<CompressedTile[]> {
  const packed: CompressedTile[] = [];
  for (const tile of tiles) {
    packed.push(packTile(tile));
    if (packed.length % TILES_PER_BATCH === 0) await yieldToUI();
  }
  return packed;
}

async function packSelection({ width, height, x, y, rgba }: SelectionClipboard): Promise<StoredSelection> {
  const tiles: CompressedTile[] = [];
  for (let top = 0; top < height; top += DEFAULT_TILE_SIZE) {
    for (let left = 0; left < width; left += DEFAULT_TILE_SIZE) {
      const tileWidth = Math.min(DEFAULT_TILE_SIZE, width - left);
      const tileHeight = Math.min(DEFAULT_TILE_SIZE, height - top);
      const pixels = new Uint8Array(tileWidth * tileHeight * 4);
      const stride = tileWidth * 4;
      for (let row = 0; row < tileHeight; row++) {
        const offset = ((top + row) * width + left) * 4;
        pixels.set(rgba.subarray(offset, offset + stride), row * stride);
      }
      tiles.push(packTile({ col: left / DEFAULT_TILE_SIZE, row: top / DEFAULT_TILE_SIZE,
        width: tileWidth, height: tileHeight, compression: 'raw', data: pixels }));
      if (tiles.length % TILES_PER_BATCH === 0) await yieldToUI();
    }
  }
  return { width, height, x, y, tiles };
}

async function unpackSelection({ width, height, x, y, tiles }: StoredSelection): Promise<SelectionClipboard> {
  const rgba = new Uint8Array(width * height * 4);
  for (const [index, tile] of tiles.entries()) {
    const stride = tile.width * 4;
    const pixels = decompressTileBuffer(tile.data, 'lz4', stride * tile.height);
    const left = tile.col * DEFAULT_TILE_SIZE;
    const top = tile.row * DEFAULT_TILE_SIZE;
    for (let row = 0; row < tile.height; row++) {
      rgba.set(pixels.subarray(row * stride, (row + 1) * stride), ((top + row) * width + left) * 4);
    }
    if ((index + 1) % TILES_PER_BATCH === 0) await yieldToUI();
  }
  return { width, height, x, y, rgba };
}

export class ClipboardStoreImpl {
  private dbPromise?: Promise<IDBDatabase>;
  private layer?: LayerClipboard | null;
  private selection?: SelectionClipboard | null;
  private layerWrite = Promise.resolve<unknown>(undefined);
  private selectionWrite = Promise.resolve<unknown>(undefined);

  private getDB(): Promise<IDBDatabase> {
    return this.dbPromise ??= new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, 1);
      request.onupgradeneeded = () => request.result.createObjectStore(STORE, { keyPath: 'id' });
      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => { db.close(); this.dbPromise = undefined; };
        resolve(db);
      };
      request.onerror = () => reject(request.error);
    }).catch((error) => {
      this.dbPromise = undefined;
      throw error;
    });
  }

  private async request<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
    const db = await this.getDB();
    return new Promise<T>((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const request = run(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(request.result);
      tx.onabort = () => reject(request.error ?? tx.error);
      request.onerror = () => reject(request.error);
    });
  }

  private async write(id: string, pack?: () => unknown | Promise<unknown>): Promise<ClipboardSaveResult> {
    try {
      if (typeof indexedDB === 'undefined') return { persisted: false, quotaExceeded: false };
      if (pack) {
        await this.getDB();
        const value = await pack();
        await this.request('readwrite', (store) => store.put({ id, value }));
      } else {
        await this.request('readwrite', (store) => store.delete(id));
      }
      return { persisted: Boolean(pack), quotaExceeded: false };
    } catch (error) {
      // A failed replacement must not resurrect the previous clipboard after a reload.
      if (pack) await this.request('readwrite', (store) => store.delete(id)).catch(() => {});
      return { persisted: false, quotaExceeded: isQuotaExceededError(error) };
    }
  }

  hasLayerClipboard(): boolean { return Boolean(this.layer); }

  saveLayerClipboard(clip: LayerClipboard | null, persist: boolean): Promise<ClipboardSaveResult> {
    this.layer = clip;
    removeLegacyLayer();
    const write = this.layerWrite.then(() => this.write(LAYER_ID,
      persist && clip ? async () => ({ ...clip, items: await packLayers(clip.items) }) : undefined));
    this.layerWrite = write;
    return write;
  }

  async loadLayerClipboard(persistEnabled: boolean): Promise<LayerClipboard | null> {
    if (this.layer !== undefined) return this.layer;
    if (!persistEnabled) return null;
    const record = await this.request('readonly', (store) => store.get(LAYER_ID)).catch(() => undefined);
    if (this.layer !== undefined) return this.layer;
    if (record) {
      removeLegacyLayer();
      this.layer = record.value;
    } else {
      const legacy = readLegacyLayer();
      if (legacy) void this.saveLayerClipboard(legacy, true);
    }
    return this.layer ?? null;
  }

  async hasPersistedLayerClipboard(): Promise<boolean> {
    await this.layerWrite;
    return Boolean(await this.request('readonly', (store) => store.getKey(LAYER_ID)).catch(() => undefined));
  }

  saveSelectionClipboard(data: SelectionClipboard | null): Promise<ClipboardSaveResult> {
    this.selection = data;
    const write = this.selectionWrite.then(() => this.write(SELECTION_ID, data ? () => packSelection(data) : undefined));
    this.selectionWrite = write;
    return write;
  }

  async loadSelectionClipboard(): Promise<SelectionClipboard | null> {
    if (this.selection !== undefined) return this.selection;
    const restored = await this.request('readonly', (store) => store.get(SELECTION_ID))
      .then((record) => record ? unpackSelection(record.value) : null).catch(() => null);
    if (this.selection === undefined) this.selection = restored;
    return this.selection;
  }

  async hasSelectionClipboard(): Promise<boolean> {
    if (this.selection !== undefined) return Boolean(this.selection);
    const key = await this.request('readonly', (store) => store.getKey(SELECTION_ID)).catch(() => undefined);
    return this.selection === undefined ? Boolean(key) : Boolean(this.selection);
  }

  clearSelectionClipboard(): Promise<ClipboardSaveResult> { return this.saveSelectionClipboard(null); }
}

export const ClipboardStore = new ClipboardStoreImpl();

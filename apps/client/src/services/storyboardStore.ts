import {
  type StoryboardDocument,
  normalizeStoryboardDocument,
} from '@atelier/shared';

const IDB_NAME = 'LuminaDrift_StoryboardStorage';
const IDB_VERSION = 1;
const IDB_STORE = 'storyboards';
const LS_PREFIX = 'lumina_storyboard_v1_';

interface StoryboardRow {
  canvasId: string;
  doc: StoryboardDocument;
  updatedAt: number;
}

type Listener = (canvasId: string, doc: StoryboardDocument | null) => void;

class StoryboardStoreImpl {
  private cache = new Map<string, StoryboardDocument>();
  private listeners = new Set<Listener>();
  private dbPromise: Promise<IDBDatabase | null> | null = null;

  private openDb(): Promise<IDBDatabase | null> {
    if (typeof indexedDB === 'undefined') return Promise.resolve(null);
    if (this.dbPromise) return this.dbPromise;
    this.dbPromise = new Promise<IDBDatabase | null>((resolve) => {
      try {
        const req = indexedDB.open(IDB_NAME, IDB_VERSION);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(IDB_STORE)) {
            db.createObjectStore(IDB_STORE, { keyPath: 'canvasId' });
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
    return this.dbPromise;
  }

  public subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(canvasId: string, doc: StoryboardDocument | null): void {
    for (const listener of this.listeners) {
      try {
        listener(canvasId, doc);
      } catch {
        // ignore listener errors
      }
    }
  }

  public getCached(canvasId: string): StoryboardDocument | null {
    return this.cache.get(canvasId) ?? null;
  }

  public async load(canvasId: string, fallbackFps = 24): Promise<StoryboardDocument | null> {
    if (!canvasId) return null;
    const cached = this.cache.get(canvasId);
    if (cached) return cached;

    const db = await this.openDb();
    if (db) {
      const row = await new Promise<StoryboardRow | null>((resolve) => {
        try {
          const tx = db.transaction(IDB_STORE, 'readonly');
          const req = tx.objectStore(IDB_STORE).get(canvasId);
          req.onsuccess = () => resolve((req.result as StoryboardRow | undefined) ?? null);
          req.onerror = () => resolve(null);
        } catch {
          resolve(null);
        }
      });
      if (row?.doc) {
        const normalized = normalizeStoryboardDocument(row.doc, fallbackFps);
        if (normalized) {
          this.cache.set(canvasId, normalized);
          return normalized;
        }
      }
    }

    try {
      if (typeof localStorage !== 'undefined') {
        const raw = localStorage.getItem(`${LS_PREFIX}${canvasId}`);
        if (raw) {
          const normalized = normalizeStoryboardDocument(JSON.parse(raw), fallbackFps);
          if (normalized) {
            this.cache.set(canvasId, normalized);
            return normalized;
          }
        }
      }
    } catch {
      // ignore localStorage read errors
    }

    return null;
  }

  public async save(canvasId: string, doc: StoryboardDocument): Promise<void> {
    if (!canvasId) return;
    const normalized = normalizeStoryboardDocument(doc, doc.fps) ?? doc;
    this.cache.set(canvasId, normalized);
    this.emit(canvasId, normalized);

    const db = await this.openDb();
    if (db) {
      await new Promise<void>((resolve) => {
        try {
          const tx = db.transaction(IDB_STORE, 'readwrite');
          tx.objectStore(IDB_STORE).put({
            canvasId,
            doc: normalized,
            updatedAt: normalized.updatedAt,
          } satisfies StoryboardRow);
          tx.oncomplete = () => resolve();
          tx.onerror = () => resolve();
        } catch {
          resolve();
        }
      });
      return;
    }

    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(`${LS_PREFIX}${canvasId}`, JSON.stringify(normalized));
      }
    } catch {
      // ignore quota fallback
    }
  }

  public async remove(canvasId: string): Promise<void> {
    if (!canvasId) return;
    this.cache.delete(canvasId);
    this.emit(canvasId, null);

    const db = await this.openDb();
    if (db) {
      await new Promise<void>((resolve) => {
        try {
          const tx = db.transaction(IDB_STORE, 'readwrite');
          tx.objectStore(IDB_STORE).delete(canvasId);
          tx.oncomplete = () => resolve();
          tx.onerror = () => resolve();
        } catch {
          resolve();
        }
      });
    }

    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.removeItem(`${LS_PREFIX}${canvasId}`);
      }
    } catch {
      // ignore
    }
  }

  /** Test helper */
  public clearMemoryCache(): void {
    this.cache.clear();
  }
}

export const StoryboardStore = new StoryboardStoreImpl();

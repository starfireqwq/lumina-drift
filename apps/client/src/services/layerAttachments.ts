/**
 * This device's copy of layer attachments (see layer-attachments.ts in @atelier/shared). Everything a
 * canvas uses is kept here whichever way the canvas is shared; useLayerAttachmentSync fetches what is
 * missing from the room and hands on what the room lacks.
 */
import { isAttachmentHash, MAX_ATTACHMENT_BYTES, sha256Hex } from '@atelier/shared';

const DB_NAME = 'LuminaDrift_LayerAttachments';
const STORE = 'attachments';

interface AttachmentRow {
  hash: string;
  bytes: Uint8Array;
  at: number;
}

export interface AttachmentStorage {
  get: (hash: string) => Promise<Uint8Array | null>;
  put: (row: AttachmentRow) => Promise<void>;
}

/** Bytes used lately; the rest is read from disk again when needed */
const MEMORY_BYTES = 32 * 1024 * 1024;

export async function attachmentHash(bytes: Uint8Array): Promise<string> {
  if (!globalThis.crypto?.subtle) return sha256Hex(bytes);
  const digest = await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

export class LayerAttachmentStore {
  private memory = new Map<string, Uint8Array>();
  /** Not on disk (storage full or unavailable): these must stay in memory */
  private pinned = new Set<string>();
  private listeners = new Set<(hash: string) => void>();

  constructor(private readonly storage: AttachmentStorage) {}

  async get(hash: string): Promise<Uint8Array | null> {
    if (!isAttachmentHash(hash)) return null;
    const known = this.memory.get(hash);
    if (known) {
      this.remember(hash, known);
      return known;
    }
    const stored = await this.storage.get(hash).catch(() => null);
    if (stored) this.remember(hash, stored);
    return stored;
  }

  /** Stores bytes made here; returns the hash to keep in the layer. Throws when they are too big */
  async put(bytes: Uint8Array): Promise<string> {
    if (!bytes.byteLength || bytes.byteLength > MAX_ATTACHMENT_BYTES) throw new Error('attachment-size');
    const hash = await attachmentHash(bytes);
    await this.keep(hash, bytes);
    return hash;
  }

  /** Stores bytes that came from a file or another painter: false when they are not what the hash says */
  async accept(hash: string, bytes: Uint8Array): Promise<boolean> {
    if (!isAttachmentHash(hash) || !bytes.byteLength || bytes.byteLength > MAX_ATTACHMENT_BYTES) return false;
    if ((await attachmentHash(bytes)) !== hash) return false;
    await this.keep(hash, bytes);
    return true;
  }

  onArrival(listener: (hash: string) => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  /** The bytes, waiting up to `ms` for another painter or the server to send them */
  async waitFor(hash: string, ms = Infinity): Promise<Uint8Array | null> {
    if (!isAttachmentHash(hash)) return null;
    let stop = () => {};
    const arrival = new Promise<void>((resolve) => {
      const off = this.onArrival((arrived) => { if (arrived === hash) resolve(); });
      const timer = Number.isFinite(ms) ? setTimeout(resolve, ms) : undefined;
      stop = () => { off(); clearTimeout(timer); };
    });
    try {
      const here = await this.get(hash);
      if (here) return here;
      await arrival;
      return await this.get(hash);
    } finally {
      stop();
    }
  }

  private async keep(hash: string, bytes: Uint8Array): Promise<void> {
    // A view into a larger buffer would be stored whole
    const own = bytes.byteLength === bytes.buffer.byteLength ? bytes : bytes.slice();
    this.pinned.add(hash);
    this.remember(hash, own);
    try {
      await this.storage.put({ hash, bytes: own, at: Date.now() });
      this.pinned.delete(hash);
    } catch (error) {
      console.warn('[Attachments] Kept in memory only:', error);
    }
    for (const listener of [...this.listeners]) listener(hash);
  }

  private remember(hash: string, bytes: Uint8Array): void {
    this.memory.delete(hash);
    this.memory.set(hash, bytes);
    let total = 0;
    for (const value of this.memory.values()) total += value.byteLength;
    for (const [key, value] of this.memory) {
      if (total <= MEMORY_BYTES) break;
      if (key === hash || this.pinned.has(key)) continue;
      this.memory.delete(key);
      total -= value.byteLength;
    }
  }
}

function indexedDbStorage(): AttachmentStorage {
  let opening: Promise<IDBDatabase> | null = null;
  const open = () => (opening ??= new Promise<IDBDatabase>((resolve, reject) => {
    if (typeof indexedDB === 'undefined') return reject(new Error('IndexedDB is unavailable.'));
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: 'hash' });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  }).catch((error) => {
    opening = null;
    throw error;
  }));
  return {
    get: async (hash) => {
      const db = await open();
      return new Promise((resolve, reject) => {
        const req = db.transaction(STORE).objectStore(STORE).get(hash);
        req.onsuccess = () => resolve((req.result as AttachmentRow | undefined)?.bytes ?? null);
        req.onerror = () => reject(req.error);
      });
    },
    put: async (row) => {
      const db = await open();
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE, 'readwrite');
        tx.objectStore(STORE).put(row);
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(tx.error);
      });
    },
  };
}

export const layerAttachments = new LayerAttachmentStore(indexedDbStorage());
